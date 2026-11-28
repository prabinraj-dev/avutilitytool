const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

// RTSP (IP camera) preview for the Device Test page.
// ffmpeg turns the camera stream into JPEG frames that are sent to the page.
// On Windows ffmpeg is downloaded once on first use (about 29 MB) and kept on this PC.
const FFMPEG_URL = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-win32-x64.gz';
const FFMPEG_SHA256 = '450d66226c79405c724e821f291cab0911e934bfa9fa2231adcab587f3e07b50';
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

// Builds rtsp://user:pass@ip:port/path from the form (or passes a full URL through).
function buildRtspUrl({ url, ip, port, username, password, path: p }) {
  if (url && String(url).trim()) {
    const u = new URL(String(url).trim());
    if (u.protocol !== 'rtsp:' && u.protocol !== 'rtsps:') throw new Error('The address must start with rtsp://');
    if (username && !u.username) u.username = username;
    if (password && !u.password) u.password = password;
    return u.toString();
  }
  const host = String(ip || '').trim();
  if (!/^[\w.-]+$/.test(host)) throw new Error('Enter the camera IP address');
  const portNum = Number(port) || 554;
  if (portNum < 1 || portNum > 65535) throw new Error('Port must be 1-65535');
  const auth = username ? `${encodeURIComponent(username)}${password ? `:${encodeURIComponent(password)}` : ''}@` : '';
  let tail = String(p || '').trim();
  if (tail && !tail.startsWith('/')) tail = `/${tail}`;
  return `rtsp://${auth}${host}:${portNum}${tail}`;
}

// The same URL with the password hidden, for showing in the page or logs.
function safeUrl(url) {
  try { const u = new URL(url); if (u.password) u.password = '***'; return u.toString(); } catch (e) { return 'rtsp://...'; }
}

// Turns ffmpeg's error text into something a person can act on.
function explain(stderr) {
  const t = String(stderr || '');
  if (/401|Unauthorized/i.test(t)) return 'The camera refused the user name or password.';
  if (/404|Not Found/i.test(t)) return 'The camera has no stream at that path or stream ID.';
  if (/Connection refused/i.test(t)) return 'The camera refused the connection on that port (RTSP is usually port 554).';
  if (/timed out|Connection timed out|No route to host|Network is unreachable|could not be found|Host is unreachable/i.test(t)) return 'The camera did not answer. Check its IP address and that this PC can reach it.';
  if (/Invalid data found|could not find codec|Unsupported/i.test(t)) return 'The stream format is not supported.';
  const line = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
  return line ? `Stream error: ${line.replace(/rtsps?:\/\/[^\s]+/g, '').slice(0, 160)}` : 'The stream stopped.';
}

// Splits a byte stream of back-to-back JPEGs into single frames.
class JpegSplitter {
  constructor(onFrame) { this.buf = Buffer.alloc(0); this.onFrame = onFrame; }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const start = this.buf.indexOf(SOI);
      if (start < 0) { this.buf = Buffer.alloc(0); return; }
      const end = this.buf.indexOf(EOI, start + 2);
      if (end < 0) { if (start > 0) this.buf = this.buf.subarray(start); if (this.buf.length > 8 * 1024 * 1024) this.buf = Buffer.alloc(0); return; }
      this.onFrame(Buffer.from(this.buf.subarray(start, end + 2)));
      this.buf = this.buf.subarray(end + 2);
    }
  }
}

class RtspManager {
  constructor({ userData, send, fetchImpl }) {
    this.userData = userData;
    this.send = send; // (channel, payload)
    this.fetch = fetchImpl;
    this.proc = null;
    this.session = 0;
  }

  ffmpegPath() {
    if (process.platform === 'win32') return path.join(this.userData, 'ffmpeg', 'ffmpeg.exe');
    try { return execFileSync('which', ['ffmpeg']).toString().trim() || null; } catch (e) { return null; }
  }

  // Makes sure ffmpeg is on this PC; downloads it on Windows the first time.
  async ensureFfmpeg() {
    const target = this.ffmpegPath();
    if (target && fs.existsSync(target)) return target;
    if (process.platform !== 'win32') throw new Error('ffmpeg is not installed on this computer.');
    this.send('rtsp:status', { state: 'downloading', percent: 0 });
    let res;
    try { res = await this.fetch(FFMPEG_URL); } catch (e) { throw new Error('No internet connection: the video helper (ffmpeg) has to be downloaded once.'); }
    if (res.status !== 200) throw new Error(`Could not download the video helper (HTTP ${res.status}).`);
    const total = Number(res.headers.get('content-length')) || 28894894;
    const chunks = [];
    let got = 0; let lastPct = -1;
    const reader = res.body.getReader();
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      got += value.length;
      const pct = Math.floor((got / total) * 100);
      if (pct !== lastPct) { lastPct = pct; this.send('rtsp:status', { state: 'downloading', percent: Math.min(pct, 100) }); }
    }
    const gz = Buffer.concat(chunks);
    if (crypto.createHash('sha256').update(gz).digest('hex') !== FFMPEG_SHA256) throw new Error('The downloaded video helper failed its integrity check, so it was not used.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}.part`, zlib.gunzipSync(gz));
    fs.renameSync(`${target}.part`, target);
    return target;
  }

  async start(params) {
    this.stop();
    const session = ++this.session;
    const url = buildRtspUrl(params);
    const ffmpeg = await this.ensureFfmpeg();
    if (session !== this.session) return { ok: false, cancelled: true };
    const transport = params.transport === 'udp' ? 'udp' : 'tcp';
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-rtsp_transport', transport, '-timeout', '8000000', // 8 s (microseconds) to connect
      '-i', url,
      '-an', '-vf', "scale='min(1280,iw)':-2", '-r', '15', '-q:v', '6', '-f', 'mjpeg', 'pipe:1',
    ];
    this.send('rtsp:status', { state: 'connecting', url: safeUrl(url) });
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    this.proc = proc;
    let stderr = '';
    let frames = 0;
    let lastSent = 0;
    const started = Date.now();
    const splitter = new JpegSplitter((jpeg) => {
      if (session !== this.session) return;
      frames += 1;
      if (frames === 1) this.send('rtsp:status', { state: 'playing', url: safeUrl(url), firstFrameMs: Date.now() - started });
      const now = Date.now();
      if (now - lastSent < 50) return; // at most ~20 frames a second to the page
      lastSent = now;
      this.send('rtsp:frame', jpeg);
    });
    proc.stdout.on('data', (c) => splitter.push(c));
    proc.stderr.on('data', (c) => { stderr = (stderr + c.toString()).slice(-4000); });
    const watchdog = setTimeout(() => {
      if (session === this.session && frames === 0) { stderr += '\nConnection timed out'; proc.kill(); }
    }, 15000);
    proc.on('error', (err) => { stderr += `\n${err.message}`; });
    proc.on('close', () => {
      clearTimeout(watchdog);
      if (session !== this.session) return;
      this.proc = null;
      this.send('rtsp:status', { state: frames ? 'stopped' : 'error', message: frames ? 'The stream ended.' : explain(stderr) });
    });
    return { ok: true, url: safeUrl(url) };
  }

  stop() {
    this.session += 1;
    if (this.proc) { try { this.proc.kill(); } catch (e) { /* gone */ } this.proc = null; }
  }
}

module.exports = {
  RtspManager, buildRtspUrl, safeUrl, explain, JpegSplitter, FFMPEG_SHA256,
};
